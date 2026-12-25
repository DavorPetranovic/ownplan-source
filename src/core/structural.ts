/**
 * Structural members (v82): beams and columns, pure model layer. A member
 * stores its placement and a section profile id; its body, plan outline and
 * snap lines are derived on read from the profile (core/profiles), so editing
 * the profile updates every member that uses it.
 *
 * Frames. A beam's reference line runs from `start` to `end` in plan at
 * `startZ` / `endZ` above its home storey; profile x points to the LEFT looking
 * along the line, profile y up (perpendicular to the line when it slopes). A
 * column's line runs straight up from its foot to its top (the stair height
 * rules, v80); profile x points along `rotation` in plan, y 90 degrees CCW.
 * In both, x, y and the line direction form a right-handed frame, so the
 * extruded prism keeps outward-facing walls.
 */
import { makeId } from './model';
import {
  DEFAULT_SECTION_PROFILE_ID,
  LEVEL_0_ID,
  RENOVATION_STATUSES,
  type Beam,
  type CardinalPoint,
  type Column,
  type Id,
  type Level,
  type RenovationStatus,
  type StructuralMember,
  type SceneModel,
} from './types';
import type { Vec2 } from './geometry/vec2';
import type { Vec3 } from './geometry/vec3';
import { extrudeOutline, type MeshData } from './mesh/extrude';
import { placedSectionRings, type SectionRings } from './profiles/shapes';
import { resolvedSectionRings } from './profiles/resolve';
import { stairSite } from './stairs/resolve';

/** Default reference point: top centre for a beam, centre for a column. */
export const DEFAULT_BEAM_ANCHOR: CardinalPoint = 8;
export const DEFAULT_COLUMN_ANCHOR: CardinalPoint = 5;
/** Height of a column whose top is not linked and that has no `height` (mm). */
export const DEFAULT_COLUMN_HEIGHT = 3000;
/** Height of a new beam's reference line above its storey (mm). */
export const DEFAULT_BEAM_Z = 2700;
/** Shortest beam in plan (mm); a shorter one is refused. */
export const MIN_BEAM_LENGTH = 1;

export const structuralMembersOf = (m: Pick<SceneModel, 'structuralMembers'>): StructuralMember[] => Object.values(m.structuralMembers ?? {});
export const isBeam = (x: StructuralMember | undefined | null): x is Beam => !!x && x.kind === 'beam';
export const isColumn = (x: StructuralMember | undefined | null): x is Column => !!x && x.kind === 'column';

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The storey a member stands on: its own, else the ground storey (null = neither exists). */
export const structuralHomeLevel = (m: Pick<SceneModel, 'levels'>, x: Pick<StructuralMember, 'levelId'>): Level | null =>
  m.levels[x.levelId ?? LEVEL_0_ID] ?? m.levels[LEVEL_0_ID] ?? null;

/**
 * Absolute Z of a column's foot and top (mm). The default height applies only
 * when no height is known; a top at or below the foot (a linked storey under a
 * raised base) gives `topZ <= baseZ`, which draws nothing, never a column
 * jumping a storey up.
 */
export const columnZRange = (m: Pick<SceneModel, 'levels'>, c: Column): { baseZ: number; topZ: number } => {
  const site = stairSite(m, c);
  const rise = site.storeyRise === null ? DEFAULT_COLUMN_HEIGHT : site.storeyRise;
  return { baseZ: site.baseZ, topZ: site.baseZ + rise };
};

/**
 * Is the member drawn on the storey `levelId`'s plan? A beam: on its home
 * storey. A column: on its home storey and on every storey whose floor lies
 * inside its height (a column from the ground to the second floor is on the
 * first-floor plan too).
 */
export const structuralOnStorey = (m: Pick<SceneModel, 'levels'>, x: StructuralMember, levelId: Id): boolean => {
  if (structuralHomeLevel(m, x)?.id === levelId) return true;
  if (x.kind !== 'column') return false;
  const level = m.levels[levelId];
  if (!level) return false;
  const { baseZ, topZ } = columnZRange(m, x);
  return level.elevation > baseZ && level.elevation < topZ;
};

/** The reference line of a member in world coordinates (mm). */
export const structuralLine = (m: Pick<SceneModel, 'levels'>, x: StructuralMember): [Vec3, Vec3] => {
  if (x.kind === 'column') {
    const { baseZ, topZ } = columnZRange(m, x);
    return [[x.position[0], x.position[1], baseZ], [x.position[0], x.position[1], topZ]];
  }
  const home = structuralHomeLevel(m, x)?.elevation ?? 0;
  return [
    [x.start[0], x.start[1], home + (finite(x.startZ) ? x.startZ : 0)],
    [x.end[0], x.end[1], home + (finite(x.endZ) ? x.endZ : 0)],
  ];
};

export interface StructuralFrame {
  origin: Vec3;
  /** Profile x in world (unit). */
  x: Vec3;
  /** Profile y in world (unit). */
  y: Vec3;
  /** Along the line, start to end (unit). */
  dir: Vec3;
  length: number;
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 | null => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

/** The frame a member's profile is placed in; null for a degenerate line (a beam shorter than 1 mm in plan, a column of no height). */
export const structuralFrame = (m: Pick<SceneModel, 'levels'>, x: StructuralMember): StructuralFrame | null => {
  const [a, b] = structuralLine(m, x);
  const v: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(v[0], v[1], v[2]);
  const dir = unit(v);
  if (!dir || length < MIN_BEAM_LENGTH) return null;
  let px: Vec3;
  if (x.kind === 'column') {
    const r = finite(x.rotation) ? x.rotation : 0;
    px = [Math.cos(r), Math.sin(r), 0];
    if (dir[2] < 0) return null; // a column whose top is below its foot
  } else {
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < MIN_BEAM_LENGTH) return null;
    // Left of the plan direction: Z x dir, horizontal.
    const left = unit(cross([0, 0, 1], dir));
    if (!left) return null;
    px = left;
  }
  const py = unit(cross(dir, px))!;
  return { origin: a, x: px, y: py, dir, length };
};

/** A member's placed profile rings (anchor on the origin, mirrored and rolled), in the profile frame. */
export const structuralSectionRings = (m: Pick<SceneModel, 'sectionProfiles'>, x: StructuralMember): SectionRings =>
  placedSectionRings(resolvedSectionRings(m, x.sectionProfileId), {
    anchor: x.anchor ?? (x.kind === 'beam' ? DEFAULT_BEAM_ANCHOR : DEFAULT_COLUMN_ANCHOR),
    roll: x.roll,
    mirrored: x.mirrored,
  });

const toWorld = (f: StructuralFrame, u: number, v: number, w: number): Vec3 => [
  f.origin[0] + f.x[0] * u + f.y[0] * v + f.dir[0] * w,
  f.origin[1] + f.x[1] * u + f.y[1] * v + f.dir[1] * w,
  f.origin[2] + f.x[2] * u + f.y[2] * v + f.dir[2] * w,
];

/**
 * A member's body: the placed profile extruded along its line (watertight, with
 * through-holes for hollow sections). World coordinates, Z up, mm. Null for a
 * degenerate member.
 */
export const buildStructuralMesh = (m: Pick<SceneModel, 'levels' | 'sectionProfiles'>, x: StructuralMember): MeshData | null => {
  const f = structuralFrame(m, x);
  if (!f) return null;
  const rings = structuralSectionRings(m, x);
  const local = extrudeOutline(rings.outer, rings.holes, 0, f.length);
  if (!local) return null;
  const pos = local.positions;
  const out = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const p = toWorld(f, pos[i], pos[i + 1], pos[i + 2]);
    out[i] = p[0];
    out[i + 1] = p[1];
    out[i + 2] = p[2];
  }
  return { positions: out, indices: local.indices };
};

/** Convex hull of plan points (CCW, monotone chain). */
const hull = (pts: Vec2[]): Vec2[] => {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const crossZ = (o: Vec2, a: Vec2, b: Vec2): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && crossZ(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Vec2[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && crossZ(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return [...lower, ...upper];
};

export interface StructuralPlan {
  /**
   * Closed plan rings: a column's placed profile (outer first, then holes; exact
   * for a vertical column); a beam's outline seen from above (the convex hull of
   * its body: exact for a straight prism without holes facing up).
   */
  rings: Vec2[][];
  /** The reference line in plan (a column: its point twice). */
  axis: [Vec2, Vec2];
}

/** What a member draws in plan. Null for a degenerate member. */
export const structuralPlan = (m: Pick<SceneModel, 'levels' | 'sectionProfiles'>, x: StructuralMember): StructuralPlan | null => {
  const f = structuralFrame(m, x);
  if (!f) return null;
  if (x.kind === 'column') {
    const rings = structuralSectionRings(m, x);
    const place = (ring: Vec2[]): Vec2[] =>
      ring.map(([u, v]): Vec2 => [f.origin[0] + f.x[0] * u + f.y[0] * v, f.origin[1] + f.x[1] * u + f.y[1] * v]);
    return { rings: [place(rings.outer), ...rings.holes.map(place)], axis: [[...x.position] as Vec2, [...x.position] as Vec2] };
  }
  const rings = structuralSectionRings(m, x);
  const pts: Vec2[] = [];
  for (const [u, v] of rings.outer) {
    for (const w of [0, f.length]) {
      const p = toWorld(f, u, v, w);
      pts.push([p[0], p[1]]);
    }
  }
  return { rings: [hull(pts)], axis: [[x.start[0], x.start[1]], [x.end[0], x.end[1]]] };
};

/** Lowest and highest Z of a member's body (mm); null for a degenerate member. */
export const structuralZBounds = (m: Pick<SceneModel, 'levels' | 'sectionProfiles'>, x: StructuralMember): { minZ: number; maxZ: number } | null => {
  const mesh = buildStructuralMesh(m, x);
  if (!mesh) return null;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) {
    minZ = Math.min(minZ, mesh.positions[i]);
    maxZ = Math.max(maxZ, mesh.positions[i]);
  }
  return { minZ, maxZ };
};

/** Snap lines of a member: its plan outline edges and its reference line. */
export const structuralSnapSegments = (m: Pick<SceneModel, 'levels' | 'sectionProfiles'>, x: StructuralMember): [Vec2, Vec2][] => {
  const plan = structuralPlan(m, x);
  if (!plan) return [];
  const out: [Vec2, Vec2][] = [];
  for (const ring of plan.rings) for (let i = 0; i < ring.length; i++) out.push([ring[i], ring[(i + 1) % ring.length]]);
  out.push(plan.axis);
  return out;
};

/** Does plan point `p` fall on the member's plan outline (inside the outer ring, outside its holes, within `tol`)? */
export const structuralHit = (m: Pick<SceneModel, 'levels' | 'sectionProfiles'>, x: StructuralMember, p: Vec2, tol = 0): boolean => {
  const plan = structuralPlan(m, x);
  if (!plan) return false;
  const inside = (ring: Vec2[]): boolean => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const near = (ring: Vec2[]): boolean => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
      if (Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) <= tol) return true;
    }
    return false;
  };
  const [outer, ...holes] = plan.rings;
  if (tol > 0 && plan.rings.some(near)) return true;
  return inside(outer) && !holes.some(inside);
};

/** What a script or tool passes to create a beam. */
export interface BeamSpec {
  kind: 'beam';
  start: Vec2;
  end: Vec2;
  /** Heights of the reference line above the home storey (mm); absent = {@link DEFAULT_BEAM_Z}. `endZ` absent = `startZ`. */
  startZ?: number;
  endZ?: number;
}

/** What a script or tool passes to create a column. */
export interface ColumnSpec {
  kind: 'column';
  position: Vec2;
  rotation?: number;
  baseOffset?: number;
  topLinked?: boolean;
  topLevelId?: Id;
  topOffset?: number;
  height?: number;
}

export type StructuralSpec = (BeamSpec | ColumnSpec) & {
  name?: string;
  sectionProfileId?: Id;
  materialId?: Id;
  anchor?: CardinalPoint;
  roll?: number;
  mirrored?: boolean;
  layerId?: Id;
  levelId?: Id;
};

const CARDINALS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
export const isCardinalPoint = (v: unknown): v is CardinalPoint => typeof v === 'number' && CARDINALS.includes(v);

/**
 * Write a new member into `m` and return its id. A default is stored as absent
 * (the profile when it is the default or unknown, the anchor when it is the
 * kind's default, roll 0, not mirrored). Throws for a beam shorter than 1 mm.
 */
export const createStructuralMember = (m: SceneModel, spec: StructuralSpec): Id => {
  const id = makeId(spec.kind);
  const count = structuralMembersOf(m).filter((x) => x.kind === spec.kind).length + 1;
  const common = {
    id,
    name: spec.name ?? `${spec.kind === 'beam' ? 'Beam' : 'Column'} ${count}`,
    ...(spec.sectionProfileId && m.sectionProfiles?.[spec.sectionProfileId] ? { sectionProfileId: spec.sectionProfileId } : {}),
    ...(spec.materialId && m.materials[spec.materialId] ? { materialId: spec.materialId } : {}),
    ...(isCardinalPoint(spec.anchor) && spec.anchor !== (spec.kind === 'beam' ? DEFAULT_BEAM_ANCHOR : DEFAULT_COLUMN_ANCHOR)
      ? { anchor: spec.anchor }
      : {}),
    ...(finite(spec.roll) && spec.roll !== 0 ? { roll: spec.roll } : {}),
    ...(spec.mirrored ? { mirrored: true } : {}),
    ...(spec.layerId ? { layerId: spec.layerId } : {}),
    ...(spec.levelId ? { levelId: spec.levelId } : {}),
  };
  let rec: StructuralMember;
  if (spec.kind === 'beam') {
    if (Math.hypot(spec.end[0] - spec.start[0], spec.end[1] - spec.start[1]) < MIN_BEAM_LENGTH) {
      throw new Error('createStructuralMember: a beam needs two different points');
    }
    const startZ = finite(spec.startZ) ? spec.startZ : DEFAULT_BEAM_Z;
    rec = {
      ...common,
      kind: 'beam',
      start: [spec.start[0], spec.start[1]],
      end: [spec.end[0], spec.end[1]],
      startZ,
      endZ: finite(spec.endZ) ? spec.endZ : startZ,
    };
  } else {
    rec = {
      ...common,
      kind: 'column',
      position: [spec.position[0], spec.position[1]],
      rotation: finite(spec.rotation) ? spec.rotation : 0,
      ...(finite(spec.baseOffset) && spec.baseOffset !== 0 ? { baseOffset: spec.baseOffset } : {}),
      ...(spec.topLinked === false ? { topLinked: false } : {}),
      ...(spec.topLevelId && m.levels[spec.topLevelId] ? { topLevelId: spec.topLevelId } : {}),
      ...(finite(spec.topOffset) && spec.topOffset !== 0 ? { topOffset: spec.topOffset } : {}),
      ...(finite(spec.height) && spec.height > 0 ? { height: spec.height } : {}),
    };
    const { baseZ, topZ } = columnZRange(m, rec);
    if (!(topZ - baseZ >= MIN_BEAM_LENGTH)) throw new Error('createStructuralMember: the column top is at or below its foot');
  }
  if (!m.structuralMembers) m.structuralMembers = {};
  m.structuralMembers[id] = rec;
  return id;
};

/**
 * An edit of a beam or column. Keys of the other kind are ignored. `null` on
 * an optional key resets it to its default (stored as absent).
 */
export interface StructuralPatch {
  name?: string;
  sectionProfileId?: Id | null;
  materialId?: Id | null;
  anchor?: number | null;
  roll?: number;
  mirrored?: boolean;
  layerId?: Id | null;
  levelId?: Id;
  renovation?: RenovationStatus;
  // beam
  start?: Vec2;
  end?: Vec2;
  startZ?: number;
  endZ?: number;
  // column
  position?: Vec2;
  rotation?: number;
  baseOffset?: number;
  topLinked?: boolean;
  topLevelId?: Id | null;
  topOffset?: number;
  height?: number;
}

const pt = (v: unknown): v is Vec2 => Array.isArray(v) && v.length >= 2 && finite(v[0]) && finite(v[1]);

/**
 * `x` with `patch` applied (a new record), or null when the result is no
 * member (a beam whose ends meet in plan). Unusable values are skipped, ids the
 * model does not have are skipped, and a default is stored as absent.
 */
export const patchedStructural = (m: Pick<SceneModel, 'sectionProfiles' | 'materials' | 'layers' | 'levels'>, x: StructuralMember, patch: StructuralPatch): StructuralMember | null => {
  const next = { ...x } as StructuralMember & Record<string, unknown>;
  if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim();
  const idKey = (k: 'sectionProfileId' | 'materialId' | 'layerId', table: Record<Id, unknown> | undefined): void => {
    if (!(k in patch)) return;
    const v = patch[k];
    if (v === null || v === '') delete next[k];
    else if (typeof v === 'string' && table?.[v]) next[k] = v;
  };
  idKey('sectionProfileId', m.sectionProfiles);
  idKey('materialId', m.materials);
  idKey('layerId', m.layers);
  if (patch.sectionProfileId === DEFAULT_SECTION_PROFILE_ID) delete next.sectionProfileId;
  if ('anchor' in patch) {
    const def = x.kind === 'beam' ? DEFAULT_BEAM_ANCHOR : DEFAULT_COLUMN_ANCHOR;
    if (patch.anchor === null || patch.anchor === def) delete next.anchor;
    else if (isCardinalPoint(patch.anchor)) next.anchor = patch.anchor;
  }
  if (finite(patch.roll)) {
    if (patch.roll === 0) delete next.roll;
    else next.roll = patch.roll;
  }
  if (typeof patch.mirrored === 'boolean') {
    if (patch.mirrored) next.mirrored = true;
    else delete next.mirrored;
  }
  if (typeof patch.levelId === 'string' && m.levels[patch.levelId]) next.levelId = patch.levelId;
  if (patch.renovation !== undefined && RENOVATION_STATUSES.includes(patch.renovation)) {
    if (patch.renovation === 'existing') delete next.renovation;
    else next.renovation = patch.renovation;
  }
  if (next.kind === 'beam') {
    if (pt(patch.start)) next.start = [patch.start[0], patch.start[1]];
    if (pt(patch.end)) next.end = [patch.end[0], patch.end[1]];
    if (finite(patch.startZ)) next.startZ = patch.startZ;
    if (finite(patch.endZ)) next.endZ = patch.endZ;
    if (Math.hypot(next.end[0] - next.start[0], next.end[1] - next.start[1]) < MIN_BEAM_LENGTH) return null;
  } else {
    if (pt(patch.position)) next.position = [patch.position[0], patch.position[1]];
    if (finite(patch.rotation)) next.rotation = patch.rotation;
    if (finite(patch.baseOffset)) {
      if (patch.baseOffset === 0) delete next.baseOffset;
      else next.baseOffset = patch.baseOffset;
    }
    if (typeof patch.topLinked === 'boolean') {
      if (patch.topLinked) delete next.topLinked;
      else next.topLinked = false;
    }
    if ('topLevelId' in patch) {
      const tid = patch.topLevelId;
      const home = structuralHomeLevel(m, next);
      if (typeof tid === 'string' && tid && m.levels[tid] && (!home || m.levels[tid].elevation > home.elevation)) next.topLevelId = tid;
      else if (!tid) delete next.topLevelId;
    }
    if (finite(patch.topOffset)) {
      if (patch.topOffset === 0) delete next.topOffset;
      else next.topOffset = patch.topOffset;
    }
    if (finite(patch.height) && patch.height > 0) next.height = patch.height;
    // A top at or below the foot is no column: the edit is refused.
    const { baseZ, topZ } = columnZRange(m, next);
    if (!(topZ - baseZ >= MIN_BEAM_LENGTH)) return null;
  }
  return next;
};

/** A member moved by `d` in plan (a new record; heights unchanged). */
export const structuralMovedBy = <T extends StructuralMember>(x: T, d: Vec2): T =>
  x.kind === 'beam'
    ? { ...x, start: [x.start[0] + d[0], x.start[1] + d[1]], end: [x.end[0] + d[0], x.end[1] + d[1]] }
    : { ...x, position: [(x as Column).position[0] + d[0], (x as Column).position[1] + d[1]] };

/** One end of a beam's reference line. */
export type BeamEnd = 'start' | 'end';
export interface BeamEndRef {
  id: Id;
  end: BeamEnd;
}

/** Beam ends this close (mm, in plan and in height) are one node, as wall ends are. */
const BEAM_NODE_TOL = 1;

/**
 * The beam ends a drag of `id`'s `end` carries: that end first, then every
 * other beam end at the same point and height on its storey (a chain of beams
 * stays joined). `detach` carries only the named end. Empty for no beam.
 */
export const beamEndDragSet = (m: Pick<SceneModel, 'structuralMembers' | 'levels'>, id: Id, end: BeamEnd, detach = false): BeamEndRef[] => {
  const own = m.structuralMembers?.[id];
  if (!isBeam(own)) return [];
  const out: BeamEndRef[] = [{ id, end }];
  if (detach) return out;
  const level = structuralHomeLevel(m, own)?.id;
  const p = own[end];
  const z = end === 'start' ? own.startZ : own.endZ;
  for (const x of structuralMembersOf(m)) {
    if (!isBeam(x) || x.id === id || structuralHomeLevel(m, x)?.id !== level) continue;
    for (const e of ['start', 'end'] as const) {
      const ez = e === 'start' ? x.startZ : x.endZ;
      if (Math.hypot(x[e][0] - p[0], x[e][1] - p[1]) <= BEAM_NODE_TOL && Math.abs(ez - z) <= BEAM_NODE_TOL) out.push({ id: x.id, end: e });
    }
  }
  return out;
};

/** `x` with one end at plan point `p` (a new record; heights unchanged). */
export const beamWithEnd = (x: Beam, end: BeamEnd, p: Vec2): Beam => ({ ...x, [end]: [p[0], p[1]] });

/**
 * The beams of {@link beamEndDragSet} with their ends moved by (dx, dy), all
 * landing on the one point. Null when a beam would lose its length (its ends meet).
 */
export const beamsWithEndMoved = (
  m: Pick<SceneModel, 'structuralMembers' | 'levels'>,
  id: Id,
  end: BeamEnd,
  dx: number,
  dy: number,
  detach = false,
): Beam[] | null => {
  const own = m.structuralMembers?.[id];
  if (!isBeam(own)) return null;
  const to: Vec2 = [own[end][0] + dx, own[end][1] + dy];
  const out: Beam[] = [];
  for (const e of beamEndDragSet(m, id, end, detach)) {
    const x = beamWithEnd(m.structuralMembers![e.id] as Beam, e.end, to);
    if (Math.hypot(x.end[0] - x.start[0], x.end[1] - x.start[1]) < MIN_BEAM_LENGTH) return null;
    out.push(x);
  }
  return out;
};

/** The plan point a member is grabbed by: a beam's start, a column's position. */
export const structuralGrip = (x: StructuralMember): Vec2 => (x.kind === 'beam' ? [x.start[0], x.start[1]] : [x.position[0], x.position[1]]);
