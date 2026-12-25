/**
 * The slabs planting can stand on, per storey: the level top of every slab as
 * it is drawn, without its holes, its stairwells and what a solid operation cut
 * away. Read from the model, never stored.
 *
 * A slab here is a plain extrusion, with a slab type or without one, that
 * nobody can walk under: its underside is less than 2 m above its storey. A
 * flat roof, a canopy or a carport drawn on the storey it covers is none. Nor
 * is a ceiling, a ramp, a footing or a solid made for the roof plan, a tilted
 * solid, a solid that only cuts others, or a part of a placed object. A slab in
 * a group of the user's own counts on the storey of the group. Layers and
 * renovation filters change what is seen, not what stands on what: as for a
 * railing on a slab, a hidden slab and one to remove still carry.
 *
 * Whether the terrain covers a slab is asked where it is read (ground.ts).
 */
import { LEVEL_0_ID, type Extrusion, type Group, type Id, type SceneModel } from '../types';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { booleanTargetIds, solidCutBody } from '../boolean/display2d';
import { isBooleanEngineReady } from '../boolean/engine';
import { isSealedTable } from '../deps/depsIndex';
import { pointInPolygon } from '../geometry/pointInPolygon';
import type { MultiPoly, PolyWithHoles } from '../geometry/polyTypes';
import { applyTransform } from '../geometry/transform';
import type { Vec2 } from '../geometry/vec2';
import { defMemberIds } from '../group';
import { buildExtrusionMesh, type MeshData } from '../mesh/extrude';
import { resolveHeight } from '../mesh/height';
import { baseZOfExtrusion } from '../model';
import { extrusionRegion, groupMemberIds, stairwellRings } from '../slabs';

export type Box = [minX: number, minY: number, maxX: number, maxY: number];

/** One level piece of the top of a slab. The same object while its shape and height stay. */
export interface SlabTop extends PolyWithHoles {
  z: number;
  box: Box;
  /** Stands for it in the `parts` of a ground reader, where it draws nothing. */
  mark: readonly never[];
}

/** The tops on one storey, the highest first. */
export interface SlabFloor {
  storey: Id;
  tops: readonly SlabTop[];
  /** The highest top over a plan point, or null where there is none. */
  at: (x: number, y: number) => SlabTop | null;
}

/** A slab whose underside is this far above its storey, or farther, is a roof over what stands there (mm). */
const HEADROOM = 2000;

/** The storey a record belongs to: its own, or the ground storey when it names none that exists. */
export const storeyOf = (levels: SceneModel['levels'], levelId?: Id): Id => (levelId && levels[levelId] ? levelId : LEVEL_0_ID);

type Tops = { z: number; pieces: MultiPoly }[];

/** A face this level is a floor; a steeper one is a slope or a side. */
const LEVEL_FACE = 0.9999;

const cutTops = new WeakMap<MeshData['positions'], { roof: number; tops: Tops }>();

/**
 * The level faces of a body that look up, joined to regions, one entry per
 * height. Where the body's underside below such a face is at `roof` or higher,
 * the face is the top of a roof and is left out.
 */
const topsOfMesh = ({ positions: p, indices }: MeshData, roof: number): Tops => {
  const hit = cutTops.get(p);
  if (hit && hit.roof === roof) return hit.tops;
  const byHeight = new Map<number, MultiPoly>();
  const undersides: { z: number; piece: PolyWithHoles }[] = [];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const [ux, uy, uz, vx, vy, vz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2], p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const up = ux * vy - uy * vx;
    const piece = (): PolyWithHoles => ({ outer: [[p[a], p[a + 1]], [p[b], p[b + 1]], [p[c], p[c + 1]]], holes: [] });
    if (up < -1e-6) {
      const z = Math.min(p[a + 2], p[b + 2], p[c + 2]);
      if (z >= roof - 0.05) undersides.push({ z, piece: piece() });
      continue;
    }
    if (up <= 1e-6 || up < LEVEL_FACE * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, up)) continue;
    const z = Math.round(p[a + 2] * 10) / 10;
    const faces = byHeight.get(z) ?? [];
    faces.push(piece());
    byHeight.set(z, faces);
  }
  const tops = [...byHeight].map(([z, faces]) => {
    const joined = polyBool('union', faces.slice(0, 1), faces.slice(1));
    const pieces = joined.ok ? joined.value : faces;
    const open = undersides.filter((u) => u.z < z).map((u) => u.piece);
    const floor = open.length ? polyBool('difference', pieces, open) : null;
    return { z, pieces: floor?.ok ? floor.value : pieces };
  });
  cutTops.set(p, { roof, tops });
  return tops;
};

const topsOf = (m: SceneModel, ex: Extrusion, height: number, targets: Set<Id>): Tops => {
  if (!(height > 0)) return [];
  const base = baseZOfExtrusion(m, ex.id);
  const above = ex.baseOffset ?? 0;
  const cut = targets.has(ex.id) ? solidCutBody(m, ex.id, targets) : null;
  if (!cut && above >= HEADROOM) return [];
  const body = cut ?? (ex.taperAngle ? buildExtrusionMesh(m, ex) : null);
  return body ? topsOfMesh(body, base - above + HEADROOM) : [{ z: base + height, pieces: extrusionRegion(m, ex, height) }];
};

export const boxOf = (ring: readonly Vec2[]): Box => {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    b[0] = Math.min(b[0], x);
    b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x);
    b[3] = Math.max(b[3], y);
  }
  return b;
};

export const boxesMeet = (a: Box, b: Box): boolean => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

const sameRing = (a: readonly Vec2[], b: readonly Vec2[]): boolean => a.length === b.length && a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1]);

/** Tops as last read, by slab and group: one that reads the same again is the same object, in every model. The longest unread go first. */
const known = new Map<string, SlabTop[]>();
/** Kept at the least; a model with more slabs than this keeps room for all of its own, twice. */
const KNOWN_LIMIT = 5000;

const keptTops = (key: string, read: Tops, room: number): SlabTop[] => {
  const was = known.get(key) ?? [];
  const tops = read.flatMap(({ z, pieces }) => pieces.filter((p) => p.outer.length >= 3).map((p) => ({ z, ...p }))).map(({ z, outer, holes }, i): SlabTop => {
    const old = was[i];
    if (old && old.z === z && sameRing(old.outer, outer) && old.holes.length === holes.length && holes.every((h, k) => sameRing(h, old.holes[k]))) return old;
    return { z, outer: outer.map(([x, y]) => [x, y]), holes: holes.map((h) => h.map(([x, y]) => [x, y])), box: boxOf(outer), mark: [] };
  });
  known.delete(key);
  known.set(key, tops);
  for (const oldest of known.keys()) {
    if (known.size <= room) break;
    known.delete(oldest);
  }
  return tops;
};

interface Placed {
  ex: Extrusion;
  group?: Group;
}

/** Every slab of the model under the storey it belongs to. */
const slabsByStorey = (m: SceneModel): Map<Id, Placed[]> => {
  const out = new Map<Id, Placed[]>();
  const targets = booleanTargetIds(m);
  // A solid that only cuts or joins others is drawn as a ghost, never as a solid.
  const ghosts = new Set<Id>();
  for (const op of Object.values(m.solidOps ?? {})) for (const id of op.operatorIds) if (!targets.has(id)) ghosts.add(id);
  const put = (levelId: Id | undefined, slab: Placed): void => {
    const { ex } = slab;
    if (ex.part || ex.roofPlan || ex.tilt || ghosts.has(ex.id) || m.memberArrays?.[ex.id]) return;
    const storey = storeyOf(m.levels, levelId);
    const list = out.get(storey);
    if (list) list.push(slab);
    else out.set(storey, [slab]);
  };
  const members = groupMemberIds(m);
  for (const ex of Object.values(m.extrusions)) if (!members.has(ex.id)) put(ex.levelId, { ex });
  for (const group of Object.values(m.groups)) {
    if (group.source || group.category) continue;
    for (const id of defMemberIds(m, group)) if (m.extrusions[id]) put(group.levelId, { ex: m.extrusions[id], group });
  }
  return out;
};

/** The records the outline of a slab is made of. */
const outlineRecords = (m: SceneModel, ex: Extrusion): unknown[] =>
  [ex.outerProfileId, ...(ex.holeProfileIds ?? [])].flatMap((id) => [m.profiles[id], ...(m.profiles[id]?.edgeIds ?? []).map((e) => m.edges[e])]);

/** Whether they are still the ones in `was`; asked of every slab after any edit, so it builds nothing. */
const sameOutline = (m: SceneModel, ex: Extrusion, was: readonly unknown[]): boolean => {
  let at = 0;
  const holes = ex.holeProfileIds ?? [];
  for (let k = -1; k < holes.length; k++) {
    const profile = m.profiles[k < 0 ? ex.outerProfileId : holes[k]];
    if (profile !== was[at++]) return false;
    if (!profile) continue;
    for (const e of profile.edgeIds) if (m.edges[e] !== was[at++]) return false;
  }
  return at === was.length;
};

/** A slab on its own, read before: its tops stand while its records, height and place do. */
const readBefore = new WeakMap<Extrusion, { z: number; height: number; outline: readonly unknown[]; tops: SlabTop[] }>();

/** Records still open to an edit in place are read anew each time. */
const isSettled = (m: SceneModel, tables: readonly (keyof SceneModel)[]): boolean => tables.every((k) => m[k] === undefined || isSealedTable(m[k]));

const tracked: readonly (keyof SceneModel)[] = ['extrusions', 'profiles', 'edges'];

/** The tops of every slab of a storey. */
const readTops = (m: SceneModel, slabs: readonly Placed[]): SlabTop[] => {
  const targets = booleanTargetIds(m);
  const settled = isSettled(m, tracked);
  const room = Math.max(KNOWN_LIMIT, 2 * (Object.keys(m.extrusions).length + slabs.length));
  return slabs.flatMap(({ ex, group }) => {
    const height = resolveHeight(m, ex);
    if (group) {
      // A member is stored in the frame of its group, which stands on the storey of the group.
      const lift = (m.levels[storeyOf(m.levels, group.levelId)]?.elevation ?? 0) - (m.levels[storeyOf(m.levels, ex.levelId)]?.elevation ?? 0);
      const place = (ring: Vec2[]): Vec2[] => ring.map((p) => applyTransform(group.transform, p));
      const read = topsOf(m, ex, height, targets).map(({ z, pieces }) => ({ z: z + lift, pieces: pieces.map((p) => ({ outer: place(p.outer), holes: p.holes.map(place) })) }));
      return keptTops(`${group.id}/${ex.id}`, read, room);
    }
    const plain = settled && !targets.has(ex.id) && stairwellRings(m, ex, height).length === 0;
    if (!plain) return keptTops(ex.id, topsOf(m, ex, height, targets), room);
    const z = baseZOfExtrusion(m, ex.id);
    const was = readBefore.get(ex);
    if (was && was.z === z && was.height === height && sameOutline(m, ex, was.outline)) return was.tops;
    const tops = keptTops(ex.id, topsOf(m, ex, height, targets), room);
    readBefore.set(ex, { z, height, outline: outlineRecords(m, ex), tops });
    return tops;
  });
};

/** A floor of more tops than this is looked up by squares of the plan. */
const FEW = 16;
/** A top over more squares than this is asked at every point instead. */
const WIDE = 16;

/** For a plan point, the places in `tops` of those that may lie over it, in order: the ones of its square, and the wide ones. */
const lookup = (tops: readonly SlabTop[]): ((x: number, y: number) => readonly [readonly number[], readonly number[]]) => {
  const all = tops.map((_, i) => i);
  if (tops.length <= FEW) return () => [all, []];
  const [x0, y0, x1, y1] = tops.reduce<Box>((b, t) => [Math.min(b[0], t.box[0]), Math.min(b[1], t.box[1]), Math.max(b[2], t.box[2]), Math.max(b[3], t.box[3])], [Infinity, Infinity, -Infinity, -Infinity]);
  const n = Math.min(128, Math.ceil(Math.sqrt(tops.length)));
  const place = (v: number, low: number, high: number): number => Math.min(n - 1, Math.max(0, Math.floor(((v - low) / Math.max(high - low, 1)) * n)));
  const squares: number[][] = [];
  const wide: number[] = [];
  tops.forEach(({ box }, i) => {
    const [c0, c1, r0, r1] = [place(box[0], x0, x1), place(box[2], x0, x1), place(box[1], y0, y1), place(box[3], y0, y1)];
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > WIDE) wide.push(i);
    else for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) (squares[r * n + c] ??= []).push(i);
  });
  return (x, y) => [squares[place(y, y0, y1) * n + place(x, x0, x1)] ?? [], wide];
};

const isOver = (t: SlabTop, x: number, y: number): boolean =>
  x >= t.box[0] && x <= t.box[2] && y >= t.box[1] && y <= t.box[3] && pointInPolygon([x, y], t.outer) && !t.holes.some((h) => pointInPolygon([x, y], h));

/** Tops, the highest first, as a floor. */
export const floorOf = (storey: Id, tops: readonly SlabTop[]): SlabFloor => {
  let near: ReturnType<typeof lookup> | null = null;
  return {
    storey,
    tops,
    at: (x, y) => {
      if (tops.length === 0) return null;
      const [square, wide] = (near ??= lookup(tops))(x, y);
      const a = square.find((i) => isOver(tops[i], x, y)) ?? Infinity;
      const b = wide.find((i) => i > a || isOver(tops[i], x, y)) ?? Infinity;
      return tops[Math.min(a, b)] ?? null;
    },
  };
};

const shapes = new WeakMap<object, string>();

/** All a storey table says but the names: a storey renamed moves no slab. */
const shapeOfLevels = (levels: SceneModel['levels']): string => {
  let shape = shapes.get(levels);
  if (shape === undefined) {
    shape = JSON.stringify(levels, (key, value: unknown) => (key === 'name' && typeof value === 'string' ? undefined : value));
    if (isSealedTable(levels)) shapes.set(levels, shape);
  }
  return shape;
};

/** What the tops are read from, when no solid operation is at work. */
const READ: readonly (keyof SceneModel)[] = [
  'extrusions', 'profiles', 'edges', 'levels', 'groups', 'componentDefs', 'solidOps', 'memberArrays', 'stairs', 'slabTypes', 'parameters', 'variables',
];
/** Records that shape no solid: an edit of these leaves the tops as they are, also where solids cut one another. */
const APART: ReadonlySet<string> = new Set<keyof SceneModel>(['plants', 'plantingAreas', 'views', 'sheets']);

type Floors = (levelId?: Id) => SlabFloor;
const kept = new WeakMap<object, { of: readonly unknown[]; floors: Floors }>();

/** The tops per storey. A storey is read when it is asked for, and once while the records it comes from stay the same. */
export const slabFloors = (m: SceneModel): Floors => {
  const cuts = Object.keys(m.solidOps ?? {}).length > 0;
  const read = (k: string): unknown => (k === 'levels' ? shapeOfLevels(m.levels) : m[k as keyof SceneModel]);
  // An operator can be any solid, so with cuts at work every other table counts; and the cut bodies come with the engine.
  const of: unknown[] = cuts ? [isBooleanEngineReady(), ...Object.keys(m).flatMap((k) => (APART.has(k) ? [] : [k, read(k)]))] : READ.map(read);
  const hit = kept.get(m.extrusions);
  if (hit && hit.of.length === of.length && hit.of.every((v, i) => v === of[i])) return hit.floors;
  let slabs: Map<Id, Placed[]> | null = null;
  const done = new Map<Id, SlabFloor>();
  const floors: Floors = (levelId) => {
    const storey = storeyOf(m.levels, levelId);
    let floor = done.get(storey);
    if (!floor) {
      const tops = readTops(m, (slabs ??= slabsByStorey(m)).get(storey) ?? []);
      done.set(storey, (floor = floorOf(storey, tops.sort((a, b) => b.z - a.z))));
    }
    return floor;
  };
  if (isSettled(m, READ)) kept.set(m.extrusions, { of, floors });
  return floors;
};
